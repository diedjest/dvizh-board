/**
 * `mount` / `unmount` and `window.__dvizh`, without a browser. `@dvizh/render`'s DOM pieces are
 * replaced by recorders; the engine's own wiring (input listeners, the dev handle, camera to
 * renderer) is real. The same wiring runs in a real browser in `e2e/engine.spec.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cores: [] as {
    camera: unknown;
    disposed: boolean;
    cameras: unknown[];
    invalidated: string[];
  }[],
  observers: [] as { callback: (s: { cssWidth: number; cssHeight: number }) => void }[],
}));

vi.mock('@dvizh/render', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  class FakeCore {
    readonly layers = { setDrawer: () => undefined, setInkCompositing: () => undefined };
    readonly record = {
      camera: undefined as unknown,
      disposed: false,
      cameras: [] as unknown[],
      invalidated: [] as string[],
    };
    constructor(_host: unknown, options: { camera: unknown }) {
      this.record.camera = options.camera;
      mocks.cores.push(this.record);
    }
    setCamera(camera: unknown): void {
      this.record.cameras.push(camera);
    }
    setBackground(): void {}
    invalidate(layer: string): void {
      this.record.invalidated.push(layer);
    }
    dispose(): void {
      this.record.disposed = true;
    }
  }
  return {
    ...actual,
    RenderCore: FakeCore,
    measure: () => ({ cssWidth: 800, cssHeight: 600 }),
    observeSize: (
      _host: unknown,
      callback: (s: { cssWidth: number; cssHeight: number }) => void,
    ) => {
      const entry = { callback };
      mocks.observers.push(entry);
      return () => {
        mocks.observers.splice(mocks.observers.indexOf(entry), 1);
      };
    },
  };
});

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

function wheel(host: FakeHost, deltaY: number, ctrlKey = false): void {
  const event = Object.assign(new Event('wheel', { cancelable: true }), {
    clientX: 100,
    clientY: 100,
    deltaX: 0,
    deltaY,
    deltaMode: 0,
    shiftKey: false,
    ctrlKey,
    altKey: false,
    metaKey: false,
  });
  host.dispatchEvent(event);
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.cores.length = 0;
  mocks.observers.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('BoardEngine.mount', () => {
  it('sets window.__dvizh in a dev build and removes it on unmount', async () => {
    const rig = await openEngine({ dev: true });
    const host = new FakeHost();
    rig.engine.mount(host as unknown as HTMLElement);
    expect(host.view.__dvizh).toBe(rig.engine);
    expect(rig.engine.mounted).toBe(true);
    rig.engine.unmount();
    expect(host.view.__dvizh).toBeUndefined();
    expect(rig.engine.mounted).toBe(false);
    await rig.engine.dispose();
  });

  it('does not set window.__dvizh in a production build', async () => {
    const rig = await openEngine({ dev: false });
    const host = new FakeHost();
    rig.engine.mount(host as unknown as HTMLElement);
    expect(host.view.__dvizh).toBeUndefined();
    await rig.engine.dispose();

    const defaulted = await openEngine();
    const other = new FakeHost();
    defaulted.engine.mount(other as unknown as HTMLElement);
    expect(other.view.__dvizh).toBeUndefined();
    await defaulted.engine.dispose();
  });

  it('does not remove a __dvizh that belongs to another engine', async () => {
    const first = await openEngine({ dev: true });
    const host = new FakeHost();
    first.engine.mount(host as unknown as HTMLElement);
    const sentinel = {};
    host.view.__dvizh = sentinel;
    first.engine.unmount();
    expect(host.view.__dvizh).toBe(sentinel);
    await first.engine.dispose();
  });

  it('refuses a second mount, and mounting after dispose', async () => {
    const rig = await openEngine();
    rig.engine.mount(new FakeHost() as unknown as HTMLElement);
    expect(() => rig.engine.mount(new FakeHost() as unknown as HTMLElement)).toThrow(
      /already mounted/,
    );
    await rig.engine.dispose();
    expect(() => rig.engine.mount(new FakeHost() as unknown as HTMLElement)).toThrow();
  });

  it('sizes the camera viewport from the host and follows resizes', async () => {
    const rig = await openEngine();
    rig.engine.mount(new FakeHost() as unknown as HTMLElement);
    expect(rig.engine.camera.viewport).toEqual({ width: 800, height: 600 });
    mocks.observers[0]!.callback({ cssWidth: 1024, cssHeight: 768 });
    expect(rig.engine.camera.viewport).toEqual({ width: 1024, height: 768 });
    await rig.engine.dispose();
    expect(mocks.observers).toHaveLength(0);
    expect(mocks.cores[0]!.disposed).toBe(true);
  });

  it('feeds host events to the pipeline, and stops after unmount', async () => {
    const rig = await openEngine();
    const host = new FakeHost();
    rig.engine.mount(host as unknown as HTMLElement);
    expect(host.style.touchAction).toBe('none');
    const before = rig.engine.camera.camera;
    wheel(host, 100);
    const panned = rig.engine.camera.camera;
    expect(panned.y).toBe(before.y + 100 / before.zoom);
    // The renderer was told about the new camera.
    expect(mocks.cores[0]!.cameras.at(-1)).toBe(panned);

    wheel(host, -200, true);
    expect(rig.engine.camera.camera.zoom).toBeGreaterThan(before.zoom);

    rig.engine.unmount();
    const after = rig.engine.camera.camera;
    wheel(host, 500);
    expect(rig.engine.camera.camera).toBe(after);
    expect(host.style.touchAction).toBe('');
    await rig.engine.dispose();
  });

  it('can be mounted again after unmount', async () => {
    const rig = await openEngine({ dev: true });
    const host = new FakeHost();
    rig.engine.mount(host as unknown as HTMLElement);
    rig.engine.unmount();
    rig.engine.mount(host as unknown as HTMLElement);
    expect(host.view.__dvizh).toBe(rig.engine);
    expect(mocks.cores).toHaveLength(2);
    await rig.engine.dispose();
    expect(host.view.__dvizh).toBeUndefined();
  });
});
