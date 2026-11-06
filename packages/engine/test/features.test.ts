/**
 * `features.lowLatencyCanvas` (Spike S1, ARCHITECTURE.md 23.1): off by default, on only when told,
 * and only ever reaches the wet-ink canvas as the `desynchronized` hint.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  options: [] as { layers?: { desynchronizedInk?: boolean } }[],
  compositing: [] as { blend: string; opacity: number }[],
}));

vi.mock('@dvizh/render', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  class FakeCore {
    readonly layers = {
      setDrawer: () => undefined,
      setInkCompositing: (c: { blend: string; opacity: number }) => mocks.compositing.push(c),
    };
    constructor(_host: unknown, options: { layers?: { desynchronizedInk?: boolean } }) {
      mocks.options.push(options);
    }
    setCamera(): void {}
    setBackground(): void {}
    invalidate(): void {}
    dispose(): void {}
  }
  return {
    ...actual,
    RenderCore: FakeCore,
    measure: () => ({ cssWidth: 800, cssHeight: 600 }),
    observeSize: () => () => undefined,
  };
});

import { DEFAULT_FEATURES, decodeFeatures } from '../src/index';
import { openEngine } from './rig';

class FakeHost extends EventTarget {
  readonly style = { touchAction: '', cursor: '', outline: '', userSelect: '' };
  tabIndex = -1;
  readonly view: { __dvizh?: unknown } = {};
  readonly ownerDocument = {
    defaultView: this.view,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
  };
  getBoundingClientRect(): { left: number; top: number } {
    return { left: 0, top: 0 };
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.options.length = 0;
  mocks.compositing.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('decodeFeatures', () => {
  it('has every flag off by default', () => {
    expect(DEFAULT_FEATURES).toEqual({ lowLatencyCanvas: false });
    expect(Object.isFrozen(DEFAULT_FEATURES)).toBe(true);
    expect(decodeFeatures(undefined)).toEqual({ lowLatencyCanvas: false });
    expect(decodeFeatures({})).toEqual({ lowLatencyCanvas: false });
  });

  it('turns a flag on only for the boolean true', () => {
    expect(decodeFeatures({ lowLatencyCanvas: true })).toEqual({ lowLatencyCanvas: true });
    for (const bad of ['true', 1, 'yes', null, {}, [], 'on', 0, false]) {
      expect(decodeFeatures({ lowLatencyCanvas: bad })).toEqual({ lowLatencyCanvas: false });
    }
  });

  it('never throws on a damaged value and ignores inherited or unknown keys', () => {
    for (const bad of [null, 5, 'x', [], [true], () => 1, Symbol('s')]) {
      expect(decodeFeatures(bad)).toEqual({ lowLatencyCanvas: false });
    }
    const inherited = Object.create({ lowLatencyCanvas: true }) as unknown;
    expect(decodeFeatures(inherited)).toEqual({ lowLatencyCanvas: false });
    expect(decodeFeatures({ somethingElse: true })).toEqual({ lowLatencyCanvas: false });
  });
});

describe('the engine and the wet-ink canvas hint', () => {
  it('does not ask for a desynchronized canvas unless the flag is on', async () => {
    const rig = await openEngine();
    expect(rig.engine.features.lowLatencyCanvas).toBe(false);
    rig.engine.mount(new FakeHost() as unknown as HTMLElement);
    expect(mocks.options).toHaveLength(1);
    expect(mocks.options[0]!.layers?.desynchronizedInk).toBe(false);
    await rig.engine.dispose();
  });

  it('passes the hint on when the flag is on', async () => {
    const rig = await openEngine({ features: { lowLatencyCanvas: true } });
    expect(rig.engine.features.lowLatencyCanvas).toBe(true);
    rig.engine.mount(new FakeHost() as unknown as HTMLElement);
    expect(mocks.options[0]!.layers?.desynchronizedInk).toBe(true);
    await rig.engine.dispose();
  });

  it('can change the hint between mounts (what the Spike S1 page does) and not before', async () => {
    const rig = await openEngine();
    const host = new FakeHost() as unknown as HTMLElement;
    rig.engine.mount(host);
    rig.engine.renderer.setLowLatencyCanvas(true);
    // The running canvas keeps what it was created with.
    expect(mocks.options).toHaveLength(1);
    expect(mocks.options[0]!.layers?.desynchronizedInk).toBe(false);
    rig.engine.unmount();
    rig.engine.mount(host);
    expect(mocks.options[1]!.layers?.desynchronizedInk).toBe(true);
    // The harness does not change the engine's own flag.
    expect(rig.engine.features.lowLatencyCanvas).toBe(false);
    await rig.engine.dispose();
  });

  it('restores the wet layer blend on a fresh mount', async () => {
    const rig = await openEngine();
    rig.engine.mount(new FakeHost() as unknown as HTMLElement);
    expect(mocks.compositing.at(-1)).toEqual({ blend: 'normal', opacity: 1 });
    await rig.engine.dispose();
  });
});
