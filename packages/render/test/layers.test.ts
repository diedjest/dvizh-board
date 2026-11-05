import { describe, expect, it } from 'vitest';
import {
  Camera,
  LayerManager,
  computeViewport,
  type LayerId,
  type StaticLayer,
} from '../src/index';
import { createFakeEnvironment, type FakeCanvas, type FakeElement } from './fakes';

function setup(css = { w: 400, h: 300 }, dpr = 1.5) {
  const env = createFakeEnvironment();
  const errors: [unknown, LayerId][] = [];
  const layers = new LayerManager(env.container, {
    document: env.doc,
    onError: (error, layer) => errors.push([error, layer]),
  });
  layers.resize(computeViewport(css.w, css.h, dpr));
  return { env, layers, errors };
}

/** Counts how often each layer ran, through drawers and a static layer. */
function instrument(layers: LayerManager) {
  const ran: LayerId[] = [];
  const staticLayer: StaticLayer = {
    draw: () => ran.push('L1'),
    invalidate: () => undefined,
  };
  layers.setStaticLayer(staticLayer);
  layers.setDrawer('L0', () => ran.push('L0'));
  layers.setDrawer('L2', () => ran.push('L2'));
  layers.setDrawer('L3', () => ran.push('L3'));
  layers.setDrawer('L5', () => ran.push('L5'));
  layers.setHostSync('L4', () => ran.push('L4'));
  layers.setHostSync('L6', () => ran.push('L6'));
  return ran;
}

const camera = new Camera();

describe('LayerManager structure', () => {
  it('stacks L0 to L6 bottom to top inside a root that fills the container', () => {
    const { env, layers } = setup();
    const container = env.container as unknown as FakeElement;
    expect(container.children).toEqual([layers.root]);
    const root = layers.root as unknown as FakeElement;
    // L1 and L3 sit in one isolated group (z-index 1) above L0, so a blend on either is taken
    // against the ink only and never against the paper.
    const group = root.children[1] as FakeElement;
    expect(group.dataset['layers']).toBe('ink');
    expect(group.style.cssText).toContain('isolation:isolate');
    const layerOf = (c: unknown): string =>
      (c as FakeCanvas | FakeElement).dataset['layer'] ?? 'ink-group';
    expect(root.children.map(layerOf)).toEqual(['L0', 'ink-group', 'L4', 'L5', 'L6']);
    expect(group.children.map(layerOf)).toEqual(['L1', 'L3']);
    expect(layers.canvas('L1')).toBe(layers.canvas('L2'));
    const zOf = (c: unknown): number =>
      Number(/z-index:(\d+)/.exec((c as { style: { cssText: string } }).style.cssText)?.[1]);
    const z = root.children.map(zOf);
    expect(z).toEqual([0, 1, 4, 5, 6]);
    expect(z).toEqual([...z].sort((a, b) => a - b));
    expect(group.children.map(zOf)).toEqual([1, 3]);
  });

  it('makes canvases inert for pointer events and hidden from assistive technology', () => {
    const { env } = setup();
    for (const canvas of env.document.canvases) {
      expect(canvas.style.cssText).toContain('pointer-events:none');
      expect(canvas.attributes['aria-hidden']).toBe('true');
    }
  });

  it('passes the desynchronized hint to the wet-ink canvas only, when asked', () => {
    const env = createFakeEnvironment();
    new LayerManager(env.container, { document: env.doc, desynchronizedInk: true });
    const hints = env.document.canvases.map(
      (c) => (c.contextOptions as { desynchronized?: boolean }).desynchronized,
    );
    expect(hints).toEqual([undefined, undefined, true, undefined]);
    const plain = createFakeEnvironment();
    new LayerManager(plain.container, { document: plain.doc });
    expect(
      plain.document.canvases.map(
        (c) => (c.contextOptions as { desynchronized?: boolean }).desynchronized,
      ),
    ).toEqual([undefined, undefined, false, undefined]);
  });
});

describe('LayerManager sizing and device pixel ratio', () => {
  it.each([1, 1.5, 2])('sizes every backing store to css * %s device pixels', (dpr) => {
    const { env, layers } = setup({ w: 400, h: 300 }, dpr);
    for (const canvas of env.document.canvases) {
      expect(canvas.width).toBe(400 * dpr);
      expect(canvas.height).toBe(300 * dpr);
    }
    expect(layers.viewport.scaleX).toBe(dpr);
  });

  it('paints in CSS pixels by scaling the context by the backing ratio', () => {
    const { env, layers } = setup({ w: 400, h: 300 }, 1.5);
    layers.setDrawer('L5', () => undefined);
    layers.drawDirty(camera);
    const overlay = env.document.canvases[3];
    const scales = overlay?.recording.calls.filter((c) => c.name === 'setTransform');
    expect(scales?.[0]?.args).toEqual([1, 0, 0, 1, 0, 0]);
    expect(scales?.some((c) => c.args.join() === '1.5,0,0,1.5,0,0')).toBe(true);
  });

  it('invalidates every layer when the size changes, and not when it stays the same', () => {
    const { layers } = setup();
    layers.drawDirty(camera);
    expect(layers.hasDirty).toBe(false);
    expect(layers.resize(computeViewport(400, 300, 1.5))).toBe(false);
    expect(layers.hasDirty).toBe(false);
    expect(layers.resize(computeViewport(401, 300, 1.5))).toBe(true);
    for (const id of ['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6'] as const) {
      expect(layers.isDirty(id)).toBe(true);
    }
  });

  it('does not write the backing size when it is unchanged (a write clears the canvas)', () => {
    const { env, layers } = setup({ w: 400, h: 300 }, 1);
    const before = env.document.canvases.map((c) => c.widthWrites);
    layers.resize(computeViewport(400, 300, 1));
    expect(env.document.canvases.map((c) => c.widthWrites)).toEqual(before);
    layers.resize(computeViewport(400, 500, 1));
    // Only the height changed, so the width is not rewritten.
    expect(env.document.canvases.map((c) => c.widthWrites)).toEqual(before);
  });

  it('paints nothing into a zero-sized viewport', () => {
    const env = createFakeEnvironment();
    const layers = new LayerManager(env.container, { document: env.doc });
    let ran = 0;
    layers.setDrawer('L0', () => (ran += 1));
    expect(layers.drawDirty(camera)).toEqual([]);
    expect(ran).toBe(0);
  });
});

describe('LayerManager dirty painting', () => {
  it('paints every layer once, bottom to top, on the first draw', () => {
    const { layers } = setup();
    const ran = instrument(layers);
    ran.length = 0;
    const painted = layers.drawDirty(camera);
    expect(ran).toEqual(['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
    expect(painted).toEqual(['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
  });

  it('paints nothing when nothing is dirty', () => {
    const { layers } = setup();
    instrument(layers);
    layers.drawDirty(camera);
    expect(layers.drawDirty(camera)).toEqual([]);
  });

  it.each(['L2', 'L3', 'L4', 'L5', 'L6'] as const)(
    'invalidating %s does not paint, clear or restore anything below L1',
    (layer) => {
      const { env, layers } = setup();
      const ran = instrument(layers);
      layers.drawDirty(camera);
      const background = env.document.canvases[0];
      const content = env.document.canvases[1];
      const backgroundCalls = background?.recording.calls.length;
      const clearsBefore = layers.clearCounts;
      const paintsBefore = layers.paintCounts;
      ran.length = 0;

      layers.invalidate(layer);
      layers.drawDirty(camera);

      expect(ran).toEqual([layer]);
      expect(background?.recording.calls.length).toBe(backgroundCalls);
      expect(layers.clearCounts.L0).toBe(clearsBefore.L0);
      expect(layers.clearCounts.L1).toBe(clearsBefore.L1);
      expect(layers.paintCounts.L0).toBe(paintsBefore.L0);
      expect(layers.paintCounts.L1).toBe(paintsBefore.L1);
      // L2 shares L1's canvas, so it is the only one allowed to touch it.
      if (layer !== 'L2') {
        expect(content?.recording.calls.filter((c) => c.name === 'clearRect')).toHaveLength(1);
      }
    },
  );

  it('repaints a hot layer without repainting static content, by restoring the snapshot', () => {
    const { env, layers } = setup();
    const ran = instrument(layers);
    layers.drawDirty(camera);
    ran.length = 0;
    const content = env.document.canvases[1];
    const clearRects = () => content?.recording.calls.filter((c) => c.name === 'clearRect').length;
    const clearsBefore = clearRects();

    layers.invalidate('L2');
    layers.drawDirty(camera);

    expect(ran).toEqual(['L2']);
    expect(layers.snapshotRestoreCount).toBe(1);
    expect(clearRects()).toBe(clearsBefore);
    const copies = content?.recording.calls.filter(
      (c) => c.name === 'set:globalCompositeOperation' && c.args[0] === 'copy',
    );
    expect(copies?.length).toBeGreaterThan(0);
    expect(content?.recording.calls.some((c) => c.name === 'drawImage')).toBe(true);
  });

  it('takes the snapshot only when there is hot content', () => {
    const { env, layers } = setup();
    layers.setStaticLayer({ draw: () => undefined, invalidate: () => undefined });
    layers.drawDirty(camera);
    expect(env.document.canvases).toHaveLength(4);
    layers.setDrawer('L2', () => undefined);
    layers.drawDirty(camera);
    expect(env.document.canvases).toHaveLength(5);
    layers.setDrawer('L2', null);
    expect(layers.isDirty('L1')).toBe(true);
  });

  it('repaints L1 and then L2 when L1 is invalidated, without restoring', () => {
    const { layers } = setup();
    const ran = instrument(layers);
    layers.drawDirty(camera);
    ran.length = 0;
    layers.invalidate('L1');
    layers.drawDirty(camera);
    expect(ran).toEqual(['L1', 'L2']);
    expect(layers.snapshotRestoreCount).toBe(0);
  });

  it('repaints L0 alone for a background change', () => {
    const { layers } = setup();
    const ran = instrument(layers);
    layers.drawDirty(camera);
    ran.length = 0;
    layers.invalidate('L0');
    layers.drawDirty(camera);
    expect(ran).toEqual(['L0']);
  });

  it('hands drawers a context in CSS pixels plus the camera and viewport', () => {
    const { layers } = setup({ w: 400, h: 300 }, 2);
    let seen: { zoom: number; width: number } | undefined;
    layers.setDrawer('L5', ({ camera: cam, viewport }) => {
      seen = { zoom: cam.zoom, width: viewport.cssWidth };
    });
    layers.drawDirty(new Camera({ zoom: 3 }));
    expect(seen).toEqual({ zoom: 3, width: 400 });
  });

  it('isolates a throwing drawer: it is reported and the other layers still paint', () => {
    const { layers, errors } = setup();
    const ran = instrument(layers);
    const boom = new Error('boom');
    layers.setDrawer('L3', () => {
      throw boom;
    });
    layers.setHostSync('L4', () => {
      throw boom;
    });
    layers.drawDirty(camera);
    expect(errors).toEqual([
      [boom, 'L3'],
      [boom, 'L4'],
    ]);
    expect(ran).toEqual(expect.arrayContaining(['L0', 'L1', 'L2', 'L5', 'L6']));
    // The failed layer is not retried every frame.
    expect(layers.hasDirty).toBe(false);
  });

  it('leaves the context balanced even when a drawer leaks a save', () => {
    const { env, layers } = setup();
    layers.setDrawer('L5', ({ dc }) => {
      dc.save();
      dc.save();
    });
    layers.drawDirty(camera);
    const overlay = env.document.canvases[3];
    const names = overlay?.recording.names() ?? [];
    expect(names.filter((n) => n === 'save')).toHaveLength(
      names.filter((n) => n === 'restore').length,
    );
  });

  it('clears the surface before every drawer runs, even a layer with no drawer', () => {
    const { env, layers } = setup();
    layers.drawDirty(camera);
    for (const index of [0, 1, 2, 3]) {
      expect(
        env.document.canvases[index]?.recording.calls.filter((c) => c.name === 'clearRect'),
      ).toHaveLength(1);
    }
  });
});

describe('LayerManager lifecycle', () => {
  it('removes its elements and frees the canvases on dispose', () => {
    const { env, layers } = setup();
    layers.setDrawer('L2', () => undefined);
    layers.drawDirty(camera);
    layers.dispose();
    expect((layers.root as unknown as FakeElement).removed).toBe(true);
    for (const canvas of env.document.canvases) {
      expect([canvas.width, canvas.height]).toEqual([0, 0]);
    }
    expect(layers.drawDirty(camera)).toEqual([]);
    layers.dispose();
  });

  it('disposes the static layer with it', () => {
    const { layers } = setup();
    let disposed = 0;
    layers.setStaticLayer({
      draw: () => undefined,
      invalidate: () => undefined,
      dispose: () => (disposed += 1),
    });
    layers.dispose();
    expect(disposed).toBe(1);
  });
});
